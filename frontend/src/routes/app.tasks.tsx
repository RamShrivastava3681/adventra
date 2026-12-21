import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Inbox,
  ListChecks,
  RefreshCw,
  Search,
} from "lucide-react";
import { PageHeader, Card, EmptyState, fmtDate, fmtMoney } from "@/components/ledger-ui";
import { useAuth } from "@/lib/auth-context";
import api from "@/lib/api-client";
import { taskTarget } from "@/lib/workflow-target";

export const Route = createFileRoute("/app/tasks")({
  validateSearch: (search: Record<string, unknown>) => ({
    area: typeof search.area === "string" ? search.area : undefined,
    workflow: typeof search.workflow === "string" ? search.workflow : undefined,
  }),
  component: TasksPage,
});

type WorkflowTask = {
  id: string;
  workflow_type?: string | null;
  doc_type?: string | null;
  doc_id?: string | null;
  stage?: string | null;
  linked_docs?: Array<{ type: string; id: string; number: string | null }>;
  doc_number?: string | null;
  counterparty?: string | null;
  doc_status?: string | null;
  owner_role?: string | null;
  assigned_user?: string | null;
  assigned_user_name?: string | null;
  due_today?: boolean;
  required_action?: string | null;
  next_action?: string | null;
  priority?: string | null;
  due_date?: string | null;
  amount?: number | null;
  status?: string | null;
  created_at?: string | null;
  overdue?: boolean;
};

type QueueTab = "open" | "mine" | "due_today" | "overdue" | "completed";
type Area = "Sales" | "Procurement" | "Warehouse" | "Finance" | "Tally" | "Marketplace" | "Other";

const PAGE_SIZE = 15;
const AREA_BY_TYPE: Record<string, Area> = {
  sales_order: "Sales",
  sales_invoice: "Sales",
  proforma: "Sales",
  purchase_order: "Procurement",
  purchase_invoice: "Procurement",
  payment: "Finance",
  grn: "Warehouse",
  dispatch: "Warehouse",
  tally: "Tally",
  marketplace_exception: "Marketplace",
};
const TABS: Array<{ key: QueueTab; label: string }> = [
  { key: "open", label: "All open" },
  { key: "mine", label: "Assigned to me" },
  { key: "due_today", label: "Due today" },
  { key: "overdue", label: "Overdue" },
  { key: "completed", label: "Completed" },
];

// Server flags use the same date and open-status rules as the Command Centre.
function isOverdue(task: WorkflowTask): boolean {
  return task.overdue === true;
}

function isDueToday(task: WorkflowTask): boolean {
  return task.due_today === true;
}

function assignedTo(task: WorkflowTask, user: { id: string; email: string } | null) {
  return !!user && (task.assigned_user === user.id || task.assigned_user === user.email);
}

function taskType(task: WorkflowTask): string {
  return String(task.doc_type ?? task.workflow_type ?? "workflow task");
}

function taskTitle(task: WorkflowTask): string {
  const type = taskType(task).replace(/_/g, " ");
  const label = type.replace(/\b\w/g, (letter) => letter.toUpperCase());
  return task.doc_number ? `${label} ${task.doc_number}` : label;
}

function taskOwner(task: WorkflowTask): string {
  return String(task.owner_role ?? "Unassigned")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function taskArea(task: WorkflowTask): Area {
  const role = String(task.owner_role ?? "").toLowerCase();
  const stage = String(task.stage ?? "").toLowerCase();
  const action = String(task.required_action ?? "").toLowerCase();
  if (/irn|eway|ewb|tally/.test(`${stage} ${action}`) || role.includes("tally")) return "Tally";
  if (role.includes("marketplace") || stage.includes("marketplace")) return "Marketplace";
  if (role.includes("warehouse")) return "Warehouse";
  if (role.includes("procurement")) return "Procurement";
  if (role.includes("finance") || role.includes("treasury")) return "Finance";
  return AREA_BY_TYPE[taskType(task)] ?? "Other";
}

function taskPriority(task: WorkflowTask): string {
  return String(task.priority ?? "normal").replace(/^\w/, (letter) => letter.toUpperCase());
}

function KpiTile({
  label,
  value,
  detail,
  icon,
  active,
  onClick,
}: {
  label: string;
  value: number;
  detail: string;
  icon: ReactNode;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-2xl border bg-card p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${
        active
          ? "border-primary/40 ring-1 ring-primary/15"
          : "border-border hover:border-primary/25"
      }`}
    >
      <span className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-primary">
          {icon}
        </span>
      </span>
      <span className="num mt-3 block text-2xl font-semibold tracking-tight">{value}</span>
      <span className="mt-1 block text-xs text-muted-foreground">{detail}</span>
    </button>
  );
}

export function TasksPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { user, isAdmin } = useAuth();
  const qc = useQueryClient();
  const assignees = useQuery({
    queryKey: ["admin-users"],
    queryFn: api.admin.users,
    enabled: isAdmin,
    staleTime: 60_000,
  });
  const assignment = useMutation({
    mutationFn: ({ id, userId }: { id: string; userId: string | null }) =>
      api.workflowTasks.assign(id, userId),
    onSuccess: (_, { userId }) => toast.success(userId ? "Task assigned" : "Task unassigned"),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not assign task"),
    onSettled: () => Promise.all([
      qc.invalidateQueries({ queryKey: ["workflow-tasks"] }),
      qc.invalidateQueries({ queryKey: ["executive-dashboard", "tasks-open"] }),
      qc.invalidateQueries({ queryKey: ["command-summary"] }),
    ]),
  });
  const navigate = useNavigate();
  const searchParams = Route.useSearch();
  const [tab, setTab] = useState<QueueTab>("open");
  const [search, setSearch] = useState("");
  const [area, setArea] = useState(searchParams.area ?? "all");
  const [priority, setPriority] = useState("all");
  const [workflow, setWorkflow] = useState(searchParams.workflow ?? "all");
  const [page, setPage] = useState(1);

  useEffect(() => {
    setArea(searchParams.area ?? "all");
    setWorkflow(searchParams.workflow ?? "all");
    setTab("open");
    setPage(1);
  }, [searchParams.area, searchParams.workflow]);

  const openQuery = useQuery({
    queryKey: ["workflow-tasks", "open"],
    queryFn: () => api.workflowTasks.list({ status: "open" }),
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
  const completedQuery = useQuery({
    queryKey: ["workflow-tasks", "done"],
    queryFn: () => api.workflowTasks.list({ status: "done" }),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const openTasks = useMemo(() => (openQuery.data ?? []) as WorkflowTask[], [openQuery.data]);
  const completedTasks = useMemo(
    () => (completedQuery.data ?? []) as WorkflowTask[],
    [completedQuery.data],
  );
  const mineCount = openTasks.filter((task) => assignedTo(task, user)).length;
  const dueTodayCount = openTasks.filter(isDueToday).length;
  const overdueCount = openTasks.filter(isOverdue).length;

  const source = tab === "completed" ? completedTasks : openTasks;
  const filteredTasks = useMemo(() => {
    let rows = source;
    if (tab === "mine") rows = rows.filter((task) => assignedTo(task, user));
    if (tab === "due_today") rows = rows.filter(isDueToday);
    if (tab === "overdue") rows = rows.filter(isOverdue);
    if (area !== "all") rows = rows.filter((task) => taskArea(task) === area);
    if (priority !== "all")
      rows = rows.filter((task) => String(task.priority ?? "normal").toLowerCase() === priority);
    if (workflow !== "all") rows = rows.filter((task) => taskType(task) === workflow);
    const term = search.trim().toLowerCase();
    if (term) {
      rows = rows.filter((task) =>
        [
          taskTitle(task),
          task.counterparty,
          task.required_action,
          task.next_action,
          task.doc_status,
          taskOwner(task),
          task.assigned_user_name,
        ]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(term)),
      );
    }
    return [...rows].sort(
      (a, b) =>
        Number(isOverdue(b)) - Number(isOverdue(a)) ||
        String(a.due_date ?? "9999").localeCompare(String(b.due_date ?? "9999")) ||
        String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")),
    );
  }, [area, priority, search, source, tab, user, workflow]);

  const areaOptions = useMemo(
    () => [...new Set([...openTasks.map(taskArea), ...(area === "all" ? [] : [area])])].sort(),
    [area, openTasks],
  );
  const workflowOptions = useMemo(
    () =>
      [...new Set([...openTasks.map(taskType), ...(workflow === "all" ? [] : [workflow])])].sort(),
    [openTasks, workflow],
  );
  const totalPages = Math.max(1, Math.ceil(filteredTasks.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = filteredTasks.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const activeQuery = tab === "completed" ? completedQuery : openQuery;

  function changeTab(nextTab: QueueTab) {
    setTab(nextTab);
    setPage(1);
  }

  function clearFilters() {
    setSearch("");
    setArea("all");
    setPriority("all");
    setWorkflow("all");
    setPage(1);
    void navigate({
      to: "/app/tasks",
      search: { area: undefined, workflow: undefined },
      replace: true,
    });
  }

  function openTask(task: WorkflowTask) {
    const target = taskTarget({
      docType: task.doc_type ?? task.workflow_type,
      docId: task.doc_id,
      stage: task.stage,
      linkedDocs: task.linked_docs,
    });
    if (target.modal === "record_irn_ewb") {
      void navigate({ to: "/app/invoices", search: { irnFor: target.id ?? task.doc_id ?? "" } });
      return;
    }
    if (target.modal === "tally_create_confirm") {
      void navigate({ to: "/app/tally-connector" });
      return;
    }
    if (target.to) {
      void navigate({
        to: target.to as never,
        search: (target.search ?? {}) as never,
      });
      return;
    }
    void navigate({ to: "/app/dashboard" });
  }

  const content = (
    <main className="mx-auto w-full max-w-[1600px] space-y-6 px-4 py-6 md:px-8 md:py-8">
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiTile
          label="Open actions"
          value={openTasks.length}
          detail="Across visible workflow queues"
          icon={<Inbox className="h-4 w-4" />}
          active={tab === "open"}
          onClick={() => changeTab("open")}
        />
        <KpiTile
          label="Assigned to me"
          value={mineCount}
          detail="Assigned to your user"
          icon={<ListChecks className="h-4 w-4" />}
          active={tab === "mine"}
          onClick={() => changeTab("mine")}
        />
        <KpiTile
          label="Due today"
          value={dueTodayCount}
          detail="Open tasks due today"
          icon={<Clock3 className="h-4 w-4" />}
          active={tab === "due_today"}
          onClick={() => changeTab("due_today")}
        />
        <KpiTile
          label="Overdue"
          value={overdueCount}
          detail="Open tasks past their due date"
          icon={<AlertTriangle className="h-4 w-4" />}
          active={tab === "overdue"}
          onClick={() => changeTab("overdue")}
        />
      </section>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav className="flex flex-wrap gap-1" aria-label="Action Centre filters">
            {TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => changeTab(item.key)}
                aria-current={tab === item.key ? "page" : undefined}
                className={`rounded-lg px-3 py-2 text-sm font-medium transition ${
                  tab === item.key
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                }`}
              >
                {item.label}
                {item.key === "completed" && (
                  <span className="ml-1.5 rounded-full bg-muted px-1.5 py-0.5 text-[10px]">
                    {completedTasks.length}
                  </span>
                )}
              </button>
            ))}
          </nav>
          <button
            type="button"
            onClick={() => {
              void openQuery.refetch();
              void completedQuery.refetch();
            }}
            disabled={openQuery.isFetching || completedQuery.isFetching}
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm font-medium transition hover:border-primary/40 hover:text-primary disabled:opacity-60"
          >
            <RefreshCw
              className={`h-4 w-4 ${openQuery.isFetching || completedQuery.isFetching ? "animate-spin" : ""}`}
            />
            Refresh
          </button>
        </div>

        <div className="mt-5 grid gap-3 border-t border-border/70 pt-5 md:grid-cols-2 xl:grid-cols-5">
          <label className="relative xl:col-span-2">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
              placeholder="Search document, customer, or action"
              className="h-10 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-sm outline-none transition focus:border-primary"
            />
          </label>
          <select
            value={area}
            onChange={(event) => {
              setArea(event.target.value);
              setPage(1);
            }}
            className="h-10 rounded-lg border border-border bg-background px-3 text-sm"
          >
            <option value="all">All areas</option>
            {areaOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
          <select
            value={priority}
            onChange={(event) => {
              setPriority(event.target.value);
              setPage(1);
            }}
            className="h-10 rounded-lg border border-border bg-background px-3 text-sm"
          >
            <option value="all">All priorities</option>
            {["urgent", "high", "normal", "low"].map((option) => (
              <option key={option} value={option}>
                {option[0].toUpperCase() + option.slice(1)}
              </option>
            ))}
          </select>
          <select
            value={workflow}
            onChange={(event) => {
              setWorkflow(event.target.value);
              setPage(1);
            }}
            className="h-10 rounded-lg border border-border bg-background px-3 text-sm"
          >
            <option value="all">All workflows</option>
            {workflowOptions.map((option) => (
              <option key={option} value={option}>
                {option.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </div>
      </Card>

      <Card
        title={tab === "completed" ? "Completed workflow actions" : "Current workflow actions"}
        action={
          <span className="text-xs text-muted-foreground">
            {filteredTasks.length} {filteredTasks.length === 1 ? "item" : "items"}
          </span>
        }
      >
        {activeQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-14 text-sm text-muted-foreground">
            <RefreshCw className="h-4 w-4 animate-spin" /> Loading live workflow tasks…
          </div>
        ) : activeQuery.isError ? (
          <div className="rounded-xl border border-sem-critical/20 bg-sem-critical/5 px-4 py-8 text-center">
            <AlertTriangle className="mx-auto h-6 w-6 text-sem-critical" />
            <p className="mt-2 text-sm font-semibold">Could not load workflow tasks</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {activeQuery.error instanceof Error ? activeQuery.error.message : "Please try again."}
            </p>
            <button
              onClick={() => void activeQuery.refetch()}
              className="mt-4 rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:border-primary/40 hover:text-primary"
            >
              Retry
            </button>
          </div>
        ) : pageItems.length === 0 ? (
          <EmptyState
            icon={<CheckCircle2 className="h-6 w-6" />}
            title={
              tab === "completed" ? "No completed tasks found" : "No tasks match these filters"
            }
            description={
              tab === "completed"
                ? "Completed workflow tasks will appear here."
                : "Your live queue is clear for this view."
            }
            action={
              search || area !== "all" || priority !== "all" || workflow !== "all" ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:border-primary/40 hover:text-primary"
                >
                  Clear filters
                </button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="-mx-5 overflow-x-auto table-wrap">
              <table className="table-premium w-full min-w-[850px] text-sm">
                <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  <tr className="border-b border-border bg-muted/30">
                    <th className="px-5 py-3 text-left font-semibold">Document</th>
                    <th className="px-4 py-3 text-left font-semibold">Area</th>
                    <th className="px-4 py-3 text-left font-semibold">Next action</th>
                    <th className="px-4 py-3 text-left font-semibold">Owner</th>
                    <th className="px-4 py-3 text-left font-semibold">Due</th>
                    <th className="px-4 py-3 text-right font-semibold">Open</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((task) => {
                    const overdue = isOverdue(task);
                    const dueDate = task.due_date;
                    return (
                      <tr
                        key={task.id}
                        className="border-b border-border/60 transition hover:bg-muted/30"
                      >
                        <td className="px-5 py-3">
                          <div className="font-medium">{taskTitle(task)}</div>
                          <div className="text-xs text-muted-foreground">
                            {task.counterparty ?? task.doc_status ?? "Workflow task"}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">{taskArea(task)}</td>
                        <td className="px-4 py-3">
                          <div>{task.required_action ?? task.next_action ?? "Review document"}</div>
                          <div
                            className={`mt-0.5 text-[10px] font-semibold ${
                              taskPriority(task).toLowerCase() === "urgent" ||
                              taskPriority(task).toLowerCase() === "high"
                                ? "text-sem-attention"
                                : "text-muted-foreground"
                            }`}
                          >
                            {taskPriority(task)}
                            {task.amount != null ? ` · ${fmtMoney(task.amount)}` : ""}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          <div>{taskOwner(task)}</div>
                          {isAdmin && tab !== "completed" ? (
                            <select
                              aria-label={`Assign ${taskTitle(task)}`}
                              className="mt-1 max-w-44 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                              value={task.assigned_user ?? ""}
                              disabled={!assignees.data || assignment.isPending}
                              onChange={(e) => assignment.mutate({ id: task.id, userId: e.target.value || null })}
                            >
                              <option value="">{assignees.isError ? "Users unavailable" : "Unassigned"}</option>
                              {task.assigned_user && !assignees.data?.some((person) => person.id === task.assigned_user) && (
                                <option value={task.assigned_user}>
                                  {task.assigned_user_name || task.assigned_user}
                                </option>
                              )}
                              {assignees.data?.map((person) => (
                                <option key={person.id} value={person.id}>
                                  {person.contact_name || person.email}{person.id === user?.id ? " (me)" : ""}
                                </option>
                              ))}
                            </select>
                          ) : task.assigned_user ? (
                            <div className="text-xs text-foreground">
                              {assignedTo(task, user) ? "Assigned to me" : task.assigned_user_name || "Assigned"}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          {dueDate ? (
                            <span className={overdue ? "font-medium text-sem-critical" : ""}>
                              {overdue ? "Overdue · " : ""}
                              {fmtDate(dueDate)}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => openTask(task)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground transition hover:-translate-y-px hover:shadow-sm"
                          >
                            Open <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="mt-4 flex items-center justify-between border-t border-border/70 pt-4 text-xs text-muted-foreground">
                <span>
                  Showing {(currentPage - 1) * PAGE_SIZE + 1}–
                  {Math.min(currentPage * PAGE_SIZE, filteredTasks.length)} of{" "}
                  {filteredTasks.length}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPage((current) => Math.max(1, current - 1))}
                    disabled={currentPage === 1}
                    className="rounded-lg border border-border px-3 py-1.5 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <span>
                    {currentPage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                    disabled={currentPage === totalPages}
                    className="rounded-lg border border-border px-3 py-1.5 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </Card>
    </main>
  );

  return (
    <div>
      {!embedded && (
        <PageHeader
          eyebrow="Workflow"
          title="Action Centre"
          description="Live work queues with direct links to the documents and actions already in your workflow."
          icon={<ListChecks className="h-5 w-5" />}
        />
      )}
      {content}
    </div>
  );
}

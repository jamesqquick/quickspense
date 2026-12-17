import { useState, useEffect, useRef, useCallback } from "react";
import { actions } from "astro:actions";
import type { Expense, ExpenseListItem, ExpenseOverview, ExpenseStatus, Category, PaginatedResult } from "@quickspense/domain";
import { ExpenseDeleteConfirm } from "./ExpenseDeleteConfirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Pagination } from "@/components/ui/pagination";
import { Trash2, Search, X, Image as ImageIcon } from "lucide-react";

const PAGE_SIZE = 20;

type BadgeVariant = "muted" | "warning" | "info" | "success" | "destructive";

const STATUS_BADGE_VARIANT: Record<ExpenseStatus, BadgeVariant> = {
  active: "success",
  processing: "warning",
  needs_review: "info",
  failed: "destructive",
};

const STATUS_LABELS: Record<ExpenseStatus, string> = {
  active: "Active",
  processing: "Processing",
  needs_review: "Needs Review",
  failed: "Failed",
};

const STATUS_TABS: Array<{ value: "" | ExpenseStatus; label: string }> = [
  { value: "active", label: "Active" },
  { value: "needs_review", label: "Needs Review" },
  { value: "processing", label: "Processing" },
  { value: "failed", label: "Failed" },
  { value: "", label: "All" },
];

function formatCents(cents: number | null): string {
  if (cents === null) return "—";
  return (cents / 100).toFixed(2);
}

type Props = {
  /** Initial status tab. Defaults to "active". */
  initialStatus?: "" | ExpenseStatus;
  initialStatusCounts: Record<string, number>;
  initialOverview: ExpenseOverview | null;
};

export function ExpenseList({ initialStatus = "active", initialStatusCounts, initialOverview }: Props) {
  const [items, setItems] = useState<ExpenseListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const [status, setStatus] = useState<"" | ExpenseStatus>(initialStatus);
  const [statusCounts, setStatusCounts] = useState(initialStatusCounts);
  const allStatusCount = Object.values(statusCounts).reduce((sum, count) => sum + count, 0);
  const statusCountsRequestRef = useRef<AbortController | null>(null);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [overviewRevision, setOverviewRevision] = useState(0);
  const [overviewResult, setOverviewResult] = useState<{
    revision: number;
    data: ExpenseOverview | null;
  }>({ revision: 0, data: initialOverview });
  const overviewLoading = overviewResult.revision !== overviewRevision;
  const overview = overviewResult.data;
  const overviewRange = startDate && endDate
    ? `${startDate} to ${endDate}`
    : startDate ? `From ${startDate}` : endDate ? `Through ${endDate}` : "All time";
  const [categoryId, setCategoryId] = useState("");

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  const [deletingExpense, setDeletingExpense] = useState<Expense | null>(null);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const handleSearchChange = useCallback((value: string) => {
    setSearch(value);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setOffset(0);
      setDebouncedSearch(value);
      setOverviewRevision((revision) => revision + 1);
    }, 300);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadFailed(false);
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (!status || status === "needs_review") params.set("includeDraftPreview", "true");
    if (startDate) params.set("startDate", startDate);
    if (endDate) params.set("endDate", endDate);
    if (categoryId) params.set("categoryId", categoryId);
    if (debouncedSearch) params.set("search", debouncedSearch);
    params.set("limit", String(PAGE_SIZE));
    params.set("offset", String(offset));

    async function fetchExpenses() {
      try {
        const res = await fetch(`/api/expenses?${params}`, { signal: controller.signal });
        if (!res.ok) {
          if (!controller.signal.aborted) setLoadFailed(true);
          return;
        }
        const data = (await res.json()) as PaginatedResult<ExpenseListItem>;
        if (!controller.signal.aborted) {
          setItems(data.items);
          setTotal(data.total);
        }
      } catch {
        if (!controller.signal.aborted) setLoadFailed(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void fetchExpenses();
    return () => controller.abort();
  }, [status, startDate, endDate, categoryId, debouncedSearch, offset, retryCount]);

  useEffect(() => {
    if (overviewRevision === 0) return;
    let ignore = false;

    async function loadOverview() {
      let overview: ExpenseOverview | null = null;
      try {
        const { data } = await actions.expense.overview({
          status: status || undefined,
          startDate: startDate || undefined,
          endDate: endDate || undefined,
          categoryId: categoryId || undefined,
          search: debouncedSearch || undefined,
        });
        overview = data ?? null;
      } catch {
        // Show the retry state if the request fails.
      }
      if (!ignore) setOverviewResult({ revision: overviewRevision, data: overview });
    }

    void loadOverview();
    return () => { ignore = true; };
  }, [status, startDate, endDate, categoryId, debouncedSearch, overviewRevision]);

  const fetchCategories = async () => {
    try {
      const res = await fetch("/api/categories");
      if (res.ok) setCategories(await res.json());
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    fetchCategories();
    return () => clearTimeout(debounceRef.current);
  }, []);

  // Sync `?status=` in URL so the dashboard cards can deep-link to a tab.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("status", status || "all");
    window.history.replaceState({}, "", url);
  }, [status]);

  const handleDeleteConfirm = async () => {
    if (!deletingExpense) return;
    if (deletingExpense.status === "active") setOverviewRevision((revision) => revision + 1);
    setItems((prev) => prev.filter((e) => e.id !== deletingExpense.id));
    setDeletingExpense(null);

    statusCountsRequestRef.current?.abort();
    const request = new AbortController();
    statusCountsRequestRef.current = request;
    try {
      const res = await fetch("/api/dashboard/expense-counts", { signal: request.signal });
      if (res.ok) {
        const counts = (await res.json()) as Record<string, number>;
        if (!request.signal.aborted) setStatusCounts(counts);
      }
    } catch (error) {
      if (!request.signal.aborted) console.error("[ExpenseList] Could not refresh expense counts:", error);
    }
  };

  const getCategoryName = (id: string | null) => {
    if (!id) return "Uncategorized";
    return categories.find((c) => c.id === id)?.name || "Unknown";
  };

  const exportHref = (() => {
    const p = new URLSearchParams();
    if (startDate) p.set("startDate", startDate);
    if (endDate) p.set("endDate", endDate);
    if (categoryId) p.set("categoryId", categoryId);
    if (debouncedSearch) p.set("search", debouncedSearch);
    const qs = p.toString();
    return `/api/expenses/export${qs ? `?${qs}` : ""}`;
  })();

  return (
    <div className="space-y-6">
      <section aria-labelledby="expense-overview-heading">
        <Card className="space-y-4 p-4 sm:p-6">
          <div>
            <h2 id="expense-overview-heading" className="text-lg font-semibold text-white">Overview</h2>
            <p className="text-sm text-slate-400">
              {status ? STATUS_LABELS[status] : "All"} expenses · {overviewRange}
            </p>
            {(!status || status === "needs_review") && (
              <p className="text-sm text-slate-400">Totals may include draft receipt amounts.</p>
            )}
          </div>
          <div aria-live="polite" aria-busy={overviewLoading}>
            {overviewLoading ? (
              <p className="text-sm text-slate-400">Updating totals…</p>
            ) : overview ? (
              <dl className="flex flex-wrap gap-x-8 gap-y-3">
                <div>
                  <dt className="text-sm text-slate-400">Total amount</dt>
                  <dd className="text-xl font-semibold tabular-nums text-white">
                    {overview.totals.length > 0
                      ? overview.totals.map(({ currency, amount }) => (
                          <span key={currency ?? ""} className="block">
                            {formatCents(amount)} {currency ?? "Currency unknown"}
                          </span>
                        ))
                      : overview.count > 0 ? "No amounts available" : "0.00"}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-slate-400">Expense count</dt>
                  <dd className="text-xl font-semibold tabular-nums text-white">{overview.count}</dd>
                </div>
              </dl>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm text-slate-400">Couldn't load the expense overview.</p>
                <Button variant="outline" size="sm" onClick={() => setOverviewRevision((revision) => revision + 1)}>
                  Try again
                </Button>
              </div>
            )}
          </div>
        </Card>
      </section>

      {/* Status tabs */}
      <div className="flex gap-2 flex-wrap">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value || "all"}
            onClick={() => {
              setStatus(tab.value);
              setOffset(0);
              setOverviewRevision((revision) => revision + 1);
            }}
            className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors duration-200 cursor-pointer ${
              status === tab.value
                ? "bg-primary-500 text-white"
                : "bg-white/5 text-slate-400 hover:bg-white/10 hover:text-slate-200"
            }`}
          >
            {tab.label} ({tab.value ? (statusCounts[tab.value] ?? 0) : allStatusCount})
          </button>
        ))}
      </div>

      {/* Search */}
      <div className="relative">
        <Input
          type="text"
          value={search}
          onChange={(e) => handleSearchChange(e.target.value)}
          placeholder="Search by merchant or notes..."
          className="pl-10"
        />
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-slate-500" />
        {search && (
          <button
            onClick={() => handleSearchChange("")}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition-colors duration-200 cursor-pointer"
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      {/* Filters */}
      <div className="grid grid-cols-2 sm:flex gap-3 sm:gap-4 sm:flex-wrap sm:items-end">
        <div>
          <Label htmlFor="expense-start-date" className="text-xs text-slate-400">From</Label>
          <Input
            id="expense-start-date"
            type="date"
            value={startDate}
            onChange={(e) => {
              setStartDate(e.target.value);
              setOffset(0);
              setOverviewRevision((revision) => revision + 1);
            }}
          />
        </div>
        <div>
          <Label htmlFor="expense-end-date" className="text-xs text-slate-400">To</Label>
          <Input
            id="expense-end-date"
            type="date"
            value={endDate}
            onChange={(e) => {
              setEndDate(e.target.value);
              setOffset(0);
              setOverviewRevision((revision) => revision + 1);
            }}
          />
        </div>
        <div className="col-span-2 sm:col-span-1">
          <Label className="text-xs text-slate-400">Category</Label>
          <Select
            value={categoryId || "__all__"}
            onValueChange={(v) => {
              setCategoryId(v === "__all__" ? "" : v);
              setOffset(0);
              setOverviewRevision((revision) => revision + 1);
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="All" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">All</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" asChild>
          <a href={exportHref}>Export CSV</a>
        </Button>
      </div>

      {/* Expense list */}
      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Card key={i} className="rounded-xl p-4 flex items-center justify-between">
              <div className="space-y-2">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-3 w-48" />
              </div>
              <div className="space-y-2 text-right">
                <Skeleton className="h-4 w-16 ml-auto" />
                <Skeleton className="h-3 w-10 ml-auto" />
              </div>
            </Card>
          ))}
        </div>
      ) : loadFailed ? (
        <div className="space-y-3 py-12 text-center">
          <p role="alert" className="text-slate-400">Couldn't load expenses.</p>
          <Button variant="outline" onClick={() => setRetryCount((count) => count + 1)}>
            Try again
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="text-slate-400 text-center py-12">No expenses found.</p>
      ) : (
        <div className="space-y-2">
          {items.map((exp) => {
            const needsReview = exp.status === "needs_review";
            const draft = exp.draft;
            const merchant = needsReview
              ? draft?.merchant?.trim() || exp.file_name || "Receipt"
              : exp.merchant;
            const suggestedCategory = draft?.suggested_category?.trim();
            const reviewSubtitle = [
              draft?.purchase_date,
              suggestedCategory && `Suggested: ${suggestedCategory}`,
            ].filter(Boolean).join(" · ") || "Open to review";
            const subtitle =
              needsReview
                ? reviewSubtitle
                : exp.status === "active"
                  ? `${exp.expense_date ?? ""} · ${getCategoryName(exp.category_id)}`
                  : exp.file_name ?? "";
            const amount = needsReview ? draft?.total_amount ?? null : exp.amount;
            const currency = needsReview ? draft?.currency?.trim().toUpperCase() : exp.currency;

            return (
              <Card
                key={exp.id}
                className="rounded-xl p-4 flex flex-wrap items-center justify-between gap-2 hover:bg-white/[0.08] transition-colors duration-200"
              >
                <a
                  href={`/expenses/${exp.id}`}
                  className="flex items-center justify-between gap-4 flex-1 min-w-0 cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="font-medium text-white truncate">
                        {merchant || (
                          <span className="text-slate-500">
                            {exp.status === "processing" ? "Pending parse..." : exp.file_name || "Expense"}
                          </span>
                        )}
                      </p>
                      {exp.status !== "active" && (
                        <Badge className="shrink-0" variant={STATUS_BADGE_VARIANT[exp.status]}>
                          {STATUS_LABELS[exp.status]}
                        </Badge>
                      )}
                      {exp.file_key && (
                        <ImageIcon
                          className="size-3.5 text-slate-500"
                          aria-label="Has attached receipt"
                        />
                      )}
                    </div>
                    {subtitle && <p className="text-sm text-slate-500 break-words">{subtitle}</p>}
                    {exp.notes && (
                      <p className="text-xs text-slate-500 mt-1 truncate">
                        {exp.notes}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    {needsReview && amount === null ? (
                      <p className="text-xs text-slate-400">Total not found</p>
                    ) : (
                      <p className="font-semibold text-white">
                        {!needsReview || currency === "USD" ? "$" : ""}{formatCents(amount)}
                      </p>
                    )}
                    {currency && (
                      <p className="text-xs text-slate-500">{currency}</p>
                    )}
                  </div>
                </a>
                {exp.status === "active" && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDeletingExpense(exp);
                    }}
                    title="Delete expense"
                    className="size-8 shrink-0 hover:text-red-400"
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {!loading && !loadFailed && (
        <Pagination
          total={total}
          limit={PAGE_SIZE}
          offset={offset}
          onPageChange={setOffset}
        />
      )}

      {deletingExpense && (
        <ExpenseDeleteConfirm
          expense={deletingExpense}
          onConfirm={handleDeleteConfirm}
          onCancel={() => setDeletingExpense(null)}
        />
      )}
    </div>
  );
}

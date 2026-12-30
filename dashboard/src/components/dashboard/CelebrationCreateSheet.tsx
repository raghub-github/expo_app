"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, PartyPopper, Search, X } from "lucide-react";

type Audience = "all" | "selected" | "individual";

type SystemUserHit = {
  id: number;
  systemUserId: string;
  fullName: string;
  email: string | null;
  mobile: string;
};

type Banner = {
  id: number;
  festivalName: string;
  message: string;
  audience: Audience;
  bgColor: string;
  textColor: string;
  showCrackers: boolean;
  startsAt: string | null;
  endsAt: string | null;
  isActive: boolean;
  targetCount: number;
  targets: SystemUserHit[];
};

const AUDIENCE_OPTIONS: { id: Audience; label: string; hint: string }[] = [
  { id: "all", label: "All users", hint: "Every dashboard system user sees this banner" },
  { id: "selected", label: "Multiple users", hint: "Only the system users you pick" },
  { id: "individual", label: "Individual user", hint: "One system user only" },
];

export const CELEBRATION_CHANGED_EVENT = "gatimitra-celebration-changed";

function audienceLabel(banner: Banner): string {
  if (banner.audience === "all") return "All users";
  if (banner.targets.length > 0) {
    return banner.targets.map((user) => `${user.fullName} · ${user.systemUserId}`).join(", ");
  }
  if (banner.audience === "individual") return "Individual user";
  return `${banner.targetCount} system users`;
}

function audiencePreview(audience: Audience, selected: SystemUserHit[]): string {
  if (audience === "all") return "Will show to every dashboard system user.";
  if (selected.length === 0) {
    return audience === "individual"
      ? "Pick one user. The banner preview follows that selected user."
      : "Pick the users who should see this banner.";
  }
  return `Will show to ${selected.map((user) => `${user.fullName} · ${user.systemUserId}`).join(", ")}.`;
}

function notifyCelebrationChanged() {
  window.dispatchEvent(new Event(CELEBRATION_CHANGED_EVENT));
}

async function requestBanners(): Promise<Banner[]> {
  const res = await fetch("/api/super-admin/celebrations", { credentials: "include" });
  const json = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    banners?: Banner[];
    error?: string;
  };
  if (!res.ok || !json.success) throw new Error(json.error || "Could not load celebrations.");
  return json.banners ?? [];
}

function toDatetimeLocal(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * The panel mounts each time the sheet opens, so every open starts from a clean form (no
 * effect has to reset it) and the published list is fetched fresh.
 */
export function CelebrationCreateSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  if (!open || typeof document === "undefined") return null;
  return <CelebrationSheetPanel onClose={onClose} />;
}

function CelebrationSheetPanel({ onClose }: { onClose: () => void }) {
  const [festivalName, setFestivalName] = useState("");
  const [message, setMessage] = useState("");
  const [audience, setAudience] = useState<Audience>("all");
  const [bgColor, setBgColor] = useState("#3ECF8E");
  const [textColor, setTextColor] = useState("#FFFFFF");
  const [showCrackers, setShowCrackers] = useState(false);
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SystemUserHit[]>([]);
  const [selected, setSelected] = useState<SystemUserHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banners, setBanners] = useState<Banner[]>([]);
  // The list is fetched as soon as the panel mounts.
  const [loading, setLoading] = useState(true);
  const [confirmRemoveId, setConfirmRemoveId] = useState<number | null>(null);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const formScrollRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<{
    festivalName: string;
    message: string;
    audience: Audience;
    bgColor: string;
    textColor: string;
    showCrackers: boolean;
    startsAt: string;
    endsAt: string;
    selected: SystemUserHit[];
  } | null>(null);

  const preview = message.trim() || "Happy festival from GatiMitra";

  const fetchBanners = useCallback(
    () =>
      requestBanners()
        .then((list) => setBanners(list))
        .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not load celebrations."))
        .finally(() => setLoading(false)),
    [],
  );

  const loadBanners = useCallback(async () => {
    setLoading(true);
    await fetchBanners();
  }, [fetchBanners]);

  useEffect(() => {
    void fetchBanners();
  }, [fetchBanners]);

  // Results are cleared where the query or audience changes (event handlers); this effect only
  // searches, 250 ms after the last keystroke.
  useEffect(() => {
    if (audience === "all") return;
    const q = query.trim();
    if (q.length < 1) return;
    const handle = window.setTimeout(() => {
      setSearching(true);
      void fetch(`/api/super-admin/celebrations/system-users?q=${encodeURIComponent(q)}`, {
        credentials: "include",
      })
        .then(async (res) => {
          const json = (await res.json().catch(() => ({}))) as { users?: SystemUserHit[] };
          setHits(json.users ?? []);
        })
        .catch(() => setHits([]))
        .finally(() => setSearching(false));
    }, 250);
    return () => window.clearTimeout(handle);
  }, [audience, query]);

  // A search answered after the query was cleared (or the audience switched to everyone) is not shown.
  const visibleHits = audience === "all" || query.trim().length < 1 ? [] : hits;

  const selectedIds = useMemo(() => new Set(selected.map((user) => user.id)), [selected]);

  function pickUser(user: SystemUserHit) {
    setSelected((current) => {
      if (audience === "individual") return [user];
      if (current.some((item) => item.id === user.id)) return current;
      return [...current, user];
    });
    setQuery("");
    setHits([]);
  }

  function resetForm() {
    setFestivalName("");
    setMessage("");
    setAudience("all");
    setBgColor("#3ECF8E");
    setTextColor("#FFFFFF");
    setShowCrackers(false);
    setStartsAt("");
    setEndsAt("");
    setSelected([]);
    setQuery("");
    setHits([]);
  }

  function fillForm(banner: Banner) {
    setFestivalName(banner.festivalName);
    setMessage(banner.message);
    setAudience(banner.audience);
    setBgColor((banner.bgColor || "#3ECF8E").toUpperCase());
    setTextColor((banner.textColor || "#FFFFFF").toUpperCase());
    setShowCrackers(banner.showCrackers);
    setStartsAt(toDatetimeLocal(banner.startsAt));
    setEndsAt(toDatetimeLocal(banner.endsAt));
    setSelected(banner.audience === "all" ? [] : banner.targets);
    setQuery("");
    setHits([]);
  }

  function startEdit(banner: Banner) {
    if (editingId == null) {
      draftRef.current = {
        festivalName,
        message,
        audience,
        bgColor,
        textColor,
        showCrackers,
        startsAt,
        endsAt,
        selected,
      };
    }
    fillForm(banner);
    setConfirmRemoveId(null);
    setEditingId(banner.id);
    setError(null);
    requestAnimationFrame(() => formScrollRef.current?.scrollTo({ top: 0 }));
  }

  function cancelEdit() {
    const draft = draftRef.current;
    draftRef.current = null;
    setEditingId(null);
    setError(null);
    if (!draft) {
      resetForm();
      return;
    }
    setFestivalName(draft.festivalName);
    setMessage(draft.message);
    setAudience(draft.audience);
    setBgColor(draft.bgColor);
    setTextColor(draft.textColor);
    setShowCrackers(draft.showCrackers);
    setStartsAt(draft.startsAt);
    setEndsAt(draft.endsAt);
    setSelected(draft.selected);
    setQuery("");
    setHits([]);
  }

  async function publish() {
    setError(null);
    if (!festivalName.trim()) {
      setError("Enter a festival name.");
      return;
    }
    if (!message.trim()) {
      setError("Enter the banner message.");
      return;
    }
    if (audience === "individual" && selected.length !== 1) {
      setError("Pick one user.");
      return;
    }
    if (audience === "selected" && selected.length < 1) {
      setError("Pick at least one user.");
      return;
    }
    if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
      setError("End time must be after start time.");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        festivalName: festivalName.trim(),
        message: message.trim(),
        audience,
        bgColor,
        textColor,
        showCrackers,
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        endsAt: endsAt ? new Date(endsAt).toISOString() : null,
        systemUserIds: audience === "all" ? [] : selected.map((user) => user.id),
      };
      const res = await fetch(
        editingId ? `/api/super-admin/celebrations/${editingId}` : "/api/super-admin/celebrations",
        {
          method: editingId ? "PATCH" : "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const json = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!res.ok || !json.success) {
        throw new Error(json.error || (editingId ? "Could not update celebration." : "Could not publish celebration."));
      }
      draftRef.current = null;
      setEditingId(null);
      resetForm();
      await loadBanners();
      notifyCelebrationChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : editingId ? "Could not update celebration." : "Could not publish celebration.");
    } finally {
      setSaving(false);
    }
  }

  async function setActive(id: number, isActive: boolean) {
    setError(null);
    const res = await fetch(`/api/super-admin/celebrations/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive }),
    });
    const json = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string };
    if (!res.ok || !json.success) {
      setError(json.error || "Could not update celebration.");
      return;
    }
    await loadBanners();
    notifyCelebrationChanged();
  }

  async function removeBanner(id: number) {
    setError(null);
    setRemovingId(id);
    try {
      const res = await fetch(`/api/super-admin/celebrations/${id}`, {
        method: "DELETE",
        credentials: "include",
      });
      const json = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!res.ok || !json.success) throw new Error(json.error || "Could not remove celebration.");
      setConfirmRemoveId(null);
      await loadBanners();
      notifyCelebrationChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove celebration.");
    } finally {
      setRemovingId(null);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[80] flex justify-end">
      <div className="absolute inset-0 bg-black/40" />
      <aside className="relative flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <PartyPopper className="h-5 w-5 text-emerald-700" />
              <h2 className="text-base font-semibold text-slate-900">Festival celebration</h2>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              {editingId
                ? "The form is filled with this celebration. Change anything, then save."
                : "Publish a banner on the control dashboard for all system users, multiple system users, or one system user."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div ref={formScrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div
            className="rounded-md px-3 py-2.5 text-center text-[13px] font-medium"
            style={{ backgroundColor: bgColor, color: textColor }}
          >
            {preview}
          </div>
          <p className="text-xs text-slate-600">{audiencePreview(audience, selected)}</p>

          <label className="block">
            <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Festival
            </span>
            <input
              value={festivalName}
              onChange={(e) => setFestivalName(e.target.value)}
              placeholder="Diwali"
              maxLength={80}
              className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-slate-400"
            />
          </label>

          <label className="block">
            <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Banner message
            </span>
            <input
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Happy Diwali from GatiMitra"
              maxLength={240}
              className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-slate-400"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
                Background
              </span>
              <span className="flex h-10 items-center gap-2 rounded-md border border-slate-200 px-2">
                <input
                  type="color"
                  value={bgColor}
                  onChange={(e) => setBgColor(e.target.value.toUpperCase())}
                  className="h-7 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
                  aria-label="Banner background color"
                />
                <input
                  value={bgColor}
                  onChange={(e) => setBgColor(e.target.value)}
                  className="min-w-0 flex-1 bg-transparent text-sm text-slate-800 outline-none"
                />
              </span>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
                Text
              </span>
              <span className="flex h-10 items-center gap-2 rounded-md border border-slate-200 px-2">
                <input
                  type="color"
                  value={textColor}
                  onChange={(e) => setTextColor(e.target.value.toUpperCase())}
                  className="h-7 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
                  aria-label="Banner text color"
                />
                <input
                  value={textColor}
                  onChange={(e) => setTextColor(e.target.value)}
                  className="min-w-0 flex-1 bg-transparent text-sm text-slate-800 outline-none"
                />
              </span>
            </label>
          </div>

          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Show to
            </p>
            <div className="grid gap-2">
              {AUDIENCE_OPTIONS.map((option) => {
                const active = audience === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      setAudience(option.id);
                      setSelected([]);
                      setQuery("");
                      setHits([]);
                    }}
                    className={`cursor-pointer rounded-md border px-3 py-2.5 text-left ${
                      active
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                    }`}
                  >
                    <span className="block text-sm font-semibold">{option.label}</span>
                    <span className={`mt-0.5 block text-xs ${active ? "text-slate-300" : "text-slate-500"}`}>
                      {option.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {audience !== "all" ? (
            <div>
              <label className="block">
                <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
                  Find user
                </span>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      if (!e.target.value.trim()) setHits([]);
                    }}
                    placeholder="Name, email, mobile, or system user id"
                    className="h-10 w-full rounded-md border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-slate-400"
                  />
                </div>
              </label>
              {searching ? <p className="mt-2 text-xs text-slate-500">Searching…</p> : null}
              {visibleHits.length > 0 ? (
                <ul className="mt-2 overflow-hidden rounded-md border border-slate-200">
                  {visibleHits.map((user) => (
                    <li key={user.id}>
                      <button
                        type="button"
                        onClick={() => pickUser(user)}
                        disabled={selectedIds.has(user.id)}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-slate-900">
                            {user.fullName}
                          </span>
                          <span className="block truncate text-xs text-slate-500">
                            {user.systemUserId}
                            {user.email ? ` · ${user.email}` : ""}
                            {user.mobile ? ` · ${user.mobile}` : ""}
                          </span>
                        </span>
                        <span className="text-xs font-medium text-slate-600">
                          {selectedIds.has(user.id) ? "Added" : "Add"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {selected.length > 0 ? (
                <div className="mt-2 space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
                    Selected user preview
                  </p>
                  {selected.map((user) => (
                    <div
                      key={user.id}
                      className="flex items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-slate-900">{user.fullName}</span>
                        <span className="block truncate text-xs text-slate-500">
                          {user.systemUserId}
                          {user.email ? ` · ${user.email}` : ""}
                          {user.mobile ? ` · ${user.mobile}` : ""}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setSelected((current) => current.filter((item) => item.id !== user.id))
                        }
                        className="cursor-pointer text-slate-500 hover:text-slate-800"
                        aria-label={`Remove ${user.fullName}`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-xs text-slate-500">
                  {audience === "individual"
                    ? "No user selected yet. Search and add the user who should see this banner."
                    : "No users selected yet. Search and add every user who should see this banner."}
                </p>
              )}
            </div>
          ) : null}

          <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-800">
            <input
              type="checkbox"
              checked={showCrackers}
              onChange={(e) => setShowCrackers(e.target.checked)}
              className="h-4 w-4 cursor-pointer rounded border-slate-300"
            />
            Show crackers on dashboard
          </label>

          <div className="grid grid-cols-1 gap-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
              Schedule
            </p>
            <p className="text-xs text-slate-500">
              Add a start time, an end time, or both. Leave both blank to show the banner now.
            </p>
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
                Starts
              </span>
              <input
                type="datetime-local"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                aria-label="Start date and time"
                className="h-10 w-full cursor-pointer rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-slate-400"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.04em] text-slate-500">
                Ends
              </span>
              <input
                type="datetime-local"
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
                aria-label="End date and time"
                className="h-10 w-full cursor-pointer rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-slate-400"
              />
            </label>
          </div>

          {error ? (
            <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
              {error}
            </p>
          ) : null}

          {editingId ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={cancelEdit}
                disabled={saving}
                className="inline-flex h-10 flex-1 cursor-pointer items-center justify-center rounded-md border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void publish()}
                disabled={saving}
                className="inline-flex h-10 flex-1 cursor-pointer items-center justify-center rounded-md bg-[#121212] px-4 text-sm font-semibold text-white hover:bg-black disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save changes"}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void publish()}
              disabled={saving}
              className="inline-flex h-10 w-full cursor-pointer items-center justify-center rounded-md bg-[#121212] px-4 text-sm font-semibold text-white hover:bg-black disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Publish banner"}
            </button>
          )}

          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-900">Published celebrations</h3>
            {loading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-5 w-5 animate-spin text-slate-500" />
              </div>
            ) : banners.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-500">No celebration banner yet.</p>
            ) : (
              <ul className="mt-2 divide-y divide-slate-100">
                {banners.map((banner) => (
                  <li key={banner.id} className="py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900">{banner.festivalName}</p>
                        <p className="mt-0.5 text-sm text-slate-600">{banner.message}</p>
                        {editingId === banner.id ? (
                          <p className="mt-1 text-xs font-medium text-slate-700">Editing in the form above</p>
                        ) : null}
                        <p className="mt-1 text-xs text-slate-500">
                          {audienceLabel(banner)} · {banner.isActive ? "Showing" : "Hidden"}
                          {banner.showCrackers ? " · Crackers" : ""}
                          {banner.startsAt ? ` · From ${new Date(banner.startsAt).toLocaleString()}` : ""}
                          {banner.endsAt ? ` · Until ${new Date(banner.endsAt).toLocaleString()}` : ""}
                        </p>
                      </div>
                      {editingId === banner.id ? null : (
                        <div className="flex shrink-0 flex-col items-end gap-1.5">
                          {confirmRemoveId === banner.id ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveId(null)}
                                disabled={removingId === banner.id}
                                className="inline-flex h-8 cursor-pointer items-center rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => void removeBanner(banner.id)}
                                disabled={removingId === banner.id}
                                className="inline-flex h-8 cursor-pointer items-center rounded-md bg-[#121212] px-2.5 text-xs font-medium text-white hover:bg-black disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {removingId === banner.id ? "Removing" : "Remove"}
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void setActive(banner.id, !banner.isActive)}
                                disabled={removingId !== null || saving}
                                className="inline-flex h-8 cursor-pointer items-center rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {banner.isActive ? "Hide" : "Show"}
                              </button>
                              <button
                                type="button"
                                onClick={() => startEdit(banner)}
                                disabled={removingId !== null || saving}
                                className="inline-flex h-8 cursor-pointer items-center rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveId(banner.id)}
                                disabled={removingId !== null || saving}
                                className="inline-flex h-8 cursor-pointer items-center rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Remove
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </aside>
    </div>,
    document.body
  );
}

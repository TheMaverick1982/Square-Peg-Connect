import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { format, parseISO, endOfMonth } from "date-fns";
import { ChefHat, Plus, Download, Mail, Check, Undo2, Pencil, Trash2, Loader2, Star } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { storeLocations, locations } from "@/lib/data";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Entry = {
  id: string; month: string; name: string; email: string | null; phone: string | null; location: string | null;
  item_name: string | null; item_description: string | null; picked: boolean; valid_until: string | null;
  emailed_at: string | null; redeemed_at: string | null; redeemed_location: string | null; notes: string | null; created_at: string;
};

const storeName = (id?: string | null) => locations.find((l) => l.id === id)?.name || "—";
const monthStart = (ym: string) => `${ym}-01`;
const monthEnd = (ym: string) => format(endOfMonth(parseISO(`${ym}-01`)), "yyyy-MM-dd");
const shortDate = (iso?: string | null) => (iso ? format(parseISO(iso), "MMM d") : "");
const blank = (ym: string) => ({ id: "", name: "", email: "", phone: "", location: "", item_name: "", item_description: "", month: ym, valid_until: monthEnd(ym), notes: "", picked: false });

export default function LtoMenu() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  // Store emails link to /lto-menu?month=YYYY-MM so the right month opens.
  const [ym, setYm] = useState(/^\d{4}-\d{2}$/.test(params.get("month") || "") ? params.get("month")! : format(new Date(), "yyyy-MM"));
  const [show, setShow] = useState("all");
  const [form, setForm] = useState<ReturnType<typeof blank> | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string>("");

  const { data: entries = [], isLoading, error } = useQuery({
    queryKey: ["lto_entries", ym],
    queryFn: async () => {
      const { data, error } = await supabase.from("lto_entries").select("*").eq("month", monthStart(ym)).order("picked", { ascending: false }).order("created_at", { ascending: true });
      if (error) throw error;
      return (data || []) as Entry[];
    },
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["lto_entries"] });

  const list = useMemo(() => entries.filter((e) =>
    show === "all" ? true : show === "picked" ? e.picked : show === "to_redeem" ? e.picked && !e.redeemed_at : !!e.redeemed_at), [entries, show]);
  const stats = { all: entries.length, picked: entries.filter((e) => e.picked).length, invited: entries.filter((e) => e.emailed_at).length, redeemed: entries.filter((e) => e.redeemed_at).length };

  const update = async (id: string, patch: Partial<Entry>, msg?: string) => {
    setBusy(id);
    const { error } = await supabase.from("lto_entries").update(patch).eq("id", id);
    setBusy("");
    if (error) toast({ title: "Couldn't save", description: error.message, variant: "destructive" });
    else { if (msg) toast({ title: msg }); refresh(); }
  };

  const save = async () => {
    if (!form) return;
    if (!form.name.trim()) { toast({ title: "Add their name", variant: "destructive" }); return; }
    setSaving(true);
    const { data: u } = await supabase.auth.getUser();
    const row = {
      name: form.name.trim(), email: form.email.trim() || null, phone: form.phone.trim() || null, location: form.location || null,
      item_name: form.item_name.trim() || null, item_description: form.item_description.trim() || null,
      month: monthStart(form.month), valid_until: form.valid_until || monthEnd(form.month), notes: form.notes.trim() || null, picked: form.picked,
    };
    const { error } = form.id
      ? await supabase.from("lto_entries").update(row).eq("id", form.id)
      : await supabase.from("lto_entries").insert({ ...row, created_by: u.user?.email || null });
    setSaving(false);
    if (error) { toast({ title: "Couldn't save", description: error.message, variant: "destructive" }); return; }
    toast({ title: form.id ? "Saved" : "Added" });
    if (form.month !== ym) setYm(form.month);
    setForm(null); refresh();
  };

  const remove = async (e: Entry) => {
    if (!window.confirm(`Remove ${e.name} from the ${format(parseISO(e.month), "MMMM")} LTO list?`)) return;
    const { error } = await supabase.from("lto_entries").delete().eq("id", e.id);
    if (error) toast({ title: "Couldn't remove", description: error.message, variant: "destructive" }); else refresh();
  };

  const invite = async (e: Entry) => {
    if (e.emailed_at && !window.confirm(`${e.name} was already emailed on ${shortDate(e.emailed_at)}. Send it again?`)) return;
    setBusy(e.id);
    try {
      const { data: sess } = await supabase.auth.getSession();
      const res = await fetch("/api/lead-email", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${sess.session?.access_token || ""}` },
        body: JSON.stringify({ mode: "lto", id: e.id }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || d.error) throw new Error(d.error || `Request failed (${res.status})`);
      toast({ title: "Invite sent", description: `${e.name} was emailed at ${d.to}.${d.storeTo ? ` ${d.store} was told to expect them (${d.storeTo}).` : " No store was notified (no favorite store set)."}` });
      refresh();
    } catch (err) {
      toast({ title: "Couldn't send", description: (err as Error).message, variant: "destructive" });
    } finally { setBusy(""); }
  };

  const exportCsv = () => {
    const headers = ["Month", "Name", "Email", "Phone", "Favorite store", "Their item", "Description", "Picked", "Good until", "Invite sent", "Redeemed", "Redeemed at store", "Notes"];
    const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = list.map((e) => [format(parseISO(e.month), "MMMM yyyy"), e.name, e.email, e.phone, storeName(e.location), e.item_name, e.item_description, e.picked ? "Yes" : "",
      e.valid_until, e.emailed_at ? format(parseISO(e.emailed_at), "yyyy-MM-dd") : "", e.redeemed_at ? format(parseISO(e.redeemed_at), "yyyy-MM-dd") : "",
      e.redeemed_location ? storeName(e.redeemed_location) : "", e.notes]);
    const csv = [headers, ...rows].map((r) => r.map(cell).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a"); a.href = url; a.download = `lto-menu-${ym}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
  };

  const set = (k: string, v: any) => setForm((f) => (f ? { ...f, [k]: v } : f));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2"><ChefHat className="w-7 h-7" />LTO Menu</h1>
          <p className="text-muted-foreground mt-1">Customers who design our monthly limited-time menu. Pick a creation and send the invite: the customer is invited to try it on us, and their favorite store is told to expect them. Mark it redeemed when they come in.</p>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <Input type="month" className="w-44" value={ym} onChange={(e) => e.target.value && setYm(e.target.value)} />
          <Button variant="outline" onClick={exportCsv} disabled={!list.length}><Download className="w-4 h-4 mr-2" />Export CSV</Button>
          <Button onClick={() => setForm(blank(ym))}><Plus className="w-4 h-4 mr-2" />Add person</Button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[["Entries", stats.all], ["Picked", stats.picked], ["Invites sent", stats.invited], ["Redeemed", stats.redeemed]].map(([l, v]) => (
          <div key={String(l)} className="border rounded-lg p-3 bg-card"><div className="text-xs text-muted-foreground">{l}</div><div className="text-2xl font-bold">{v}</div></div>
        ))}
      </div>

      <div className="flex justify-between items-center gap-2">
        <div className="text-sm text-muted-foreground">{format(parseISO(`${ym}-01`), "MMMM yyyy")}</div>
        <Select value={show} onValueChange={setShow}>
          <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Everyone</SelectItem>
            <SelectItem value="picked">Picked</SelectItem>
            <SelectItem value="to_redeem">Picked, not redeemed yet</SelectItem>
            <SelectItem value="redeemed">Redeemed</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {error ? <div className="text-sm text-destructive">Couldn't load: {(error as Error).message}. (Has the LTO SQL been run in Supabase?)</div>
        : isLoading ? <div className="p-6 text-center text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin inline" /></div>
        : !list.length ? <div className="p-10 text-center text-muted-foreground border-2 border-dashed rounded-lg">No one here yet for this month. Click <b>Add person</b>.</div>
        : <div className="space-y-3">{list.map((e) => (
          <div key={e.id} className={`border rounded-lg p-4 bg-card ${e.picked ? "border-amber-400" : ""}`}>
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold text-lg">{e.name}</span>
                  {e.picked && <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 flex items-center gap-1"><Star className="w-3 h-3" />Picked</span>}
                  {e.emailed_at && <span className="text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-800">Invited {shortDate(e.emailed_at)}</span>}
                  {e.redeemed_at && <span className="text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-800">Redeemed {shortDate(e.redeemed_at)}{e.redeemed_location ? ` · ${storeName(e.redeemed_location)}` : ""}</span>}
                </div>
                <div className="text-sm text-muted-foreground">{[e.email, e.phone, e.location ? `Favorite: ${storeName(e.location)}` : null].filter(Boolean).join(" · ")}</div>
                {e.item_name && <div className="mt-2"><span className="font-medium">{e.item_name}</span>{e.item_description && <span className="text-sm text-muted-foreground"> — {e.item_description}</span>}</div>}
                {e.picked && e.valid_until && !e.redeemed_at && <div className="text-xs text-muted-foreground mt-1">Free item good through {format(parseISO(e.valid_until), "MMMM d")}</div>}
                {e.notes && <div className="text-sm mt-1 italic text-muted-foreground">{e.notes}</div>}
              </div>
              <div className="flex flex-wrap gap-2 shrink-0">
                {busy === e.id && <Loader2 className="w-4 h-4 animate-spin self-center" />}
                <Button size="sm" variant={e.picked ? "secondary" : "outline"} onClick={() => update(e.id, { picked: !e.picked }, e.picked ? "Un-picked" : "Picked for the menu")}>
                  <Star className="w-4 h-4 mr-1" />{e.picked ? "Picked" : "Pick"}
                </Button>
                {e.picked && (
                  <Button size="sm" variant="outline" disabled={!e.email || !e.item_name || busy === e.id} title={!e.email ? "No email address" : !e.item_name ? "Add the item name first" : ""} onClick={() => invite(e)}>
                    <Mail className="w-4 h-4 mr-1" />{e.emailed_at ? "Resend invite" : "Send invite"}
                  </Button>
                )}
                {e.picked && (e.redeemed_at
                  ? <Button size="sm" variant="ghost" onClick={() => update(e.id, { redeemed_at: null, redeemed_location: null }, "Marked not redeemed")}><Undo2 className="w-4 h-4 mr-1" />Undo redeemed</Button>
                  : <Button size="sm" onClick={() => update(e.id, { redeemed_at: new Date().toISOString(), redeemed_location: e.location }, "Marked redeemed")}><Check className="w-4 h-4 mr-1" />Mark redeemed</Button>)}
                <Button size="icon" variant="ghost" title="Edit" onClick={() => setForm({ id: e.id, name: e.name, email: e.email || "", phone: e.phone || "", location: e.location || "", item_name: e.item_name || "", item_description: e.item_description || "", month: e.month.slice(0, 7), valid_until: e.valid_until || monthEnd(e.month.slice(0, 7)), notes: e.notes || "", picked: e.picked })}><Pencil className="w-4 h-4" /></Button>
                <Button size="icon" variant="ghost" title="Remove" onClick={() => remove(e)}><Trash2 className="w-4 h-4" /></Button>
              </div>
            </div>
          </div>
        ))}</div>}

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Edit LTO entry" : "Add a customer creation"}</DialogTitle>
            <DialogDescription>Who designed it, how to reach them, and what they came up with.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2"><Label>Name *</Label><Input value={form.name} onChange={(e) => set("name", e.target.value)} /></div>
              <div><Label>Email</Label><Input type="email" value={form.email} onChange={(e) => set("email", e.target.value)} /></div>
              <div><Label>Phone</Label><Input value={form.phone} onChange={(e) => set("phone", e.target.value)} /></div>
              <div className="col-span-2"><Label>Favorite location</Label>
                <Select value={form.location || "none"} onValueChange={(v) => set("location", v === "none" ? "" : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="none">Not sure</SelectItem>{storeLocations.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="col-span-2"><Label>Their menu item</Label><Input value={form.item_name} onChange={(e) => set("item_name", e.target.value)} placeholder="e.g. The Hot Honey Hen" /></div>
              <div className="col-span-2"><Label>Description</Label><Textarea rows={2} value={form.item_description} onChange={(e) => set("item_description", e.target.value)} placeholder="What's on it" /></div>
              <div><Label>LTO month</Label><Input type="month" value={form.month} onChange={(e) => { const v = e.target.value; if (v) setForm((f) => f ? { ...f, month: v, valid_until: monthEnd(v) } : f); }} /></div>
              <div><Label>Free item good until</Label><Input type="date" value={form.valid_until} onChange={(e) => set("valid_until", e.target.value)} /></div>
              <label className="col-span-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.picked} onChange={(e) => set("picked", e.target.checked)} />We picked this one for the menu</label>
              <div className="col-span-2"><Label>Notes</Label><Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button onClick={save} disabled={saving}>{saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

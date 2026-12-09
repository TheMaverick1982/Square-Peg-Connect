import { useEffect, useState } from "react";
import { format } from "date-fns";
import { CalendarCheck, Loader2, Send } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { locations } from "@/lib/data";
import { useEmployee } from "@/lib/EmployeeContext";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

const KEY = "confirmed_events";
const DEFAULT = ["hr@squarepegpizzeria.com"];
const parseEmails = (t: string) => Array.from(new Set(t.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean)));

/** Admin: who gets the all-stores daily email + "confirmed" alerts, and a place to send test emails. */
export function EventEmailsButton() {
  const { profile } = useEmployee();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [recipients, setRecipients] = useState("");
  const [saving, setSaving] = useState(false);
  const [to, setTo] = useState("");
  const [date, setDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [which, setWhich] = useState("all");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<string>("");

  useEffect(() => {
    if (!open) return;
    setResult("");
    supabase.auth.getUser().then(({ data }) => setTo((t) => t || data.user?.email || ""));
    supabase.from("notification_settings").select("recipients").eq("key", KEY).maybeSingle()
      .then(({ data }) => setRecipients(((data?.recipients as string[] | undefined) ?? DEFAULT).join("\n")));
  }, [open]);

  if (profile?.role !== "admin") return null;

  const save = async () => {
    const list = parseEmails(recipients);
    const bad = list.filter((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
    if (bad.length) { toast({ title: "Check the addresses", description: bad.join(", "), variant: "destructive" }); return; }
    setSaving(true);
    const { error } = await supabase.from("notification_settings").upsert({ key: KEY, recipients: list, updated_at: new Date().toISOString() });
    setSaving(false);
    if (error) toast({ title: "Couldn't save", description: error.message, variant: "destructive" });
    else toast({ title: "Saved", description: list.length ? `${list.length} recipient${list.length === 1 ? "" : "s"}.` : "No one will get the all-stores emails." });
  };

  const sendTest = async () => {
    setSending(true); setResult("");
    try {
      const { data: sess } = await supabase.auth.getSession();
      const res = await fetch("/api/lead-email", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${sess.session?.access_token || ""}` },
        body: JSON.stringify({ mode: "daily_test", to, date, store: which }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || d.error) throw new Error(d.error || `Request failed (${res.status})`);
      if (d.note) setResult(d.note);
      else setResult(`Sent to ${to}: ${(d.sent || []).map((x: any) => `${x.store} (${x.events} event${x.events === 1 ? "" : "s"})${x.sent ? "" : " — failed"}`).join(", ")}.`);
    } catch (e) {
      setResult(`Couldn't send: ${(e as Error).message}`);
    } finally { setSending(false); }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="outline"><CalendarCheck className="w-4 h-4 mr-2" />Event emails</Button></DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Daily & confirmed event emails</DialogTitle>
          <DialogDescription>
            Every morning at 8am Eastern, each store gets its own "Today at…" email, and the people below get one all-stores email.
            When a catering order, fundraiser, large reservation or pizza class is marked Confirmed, its store and the people below get the details right away.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Label>All-stores recipients (one per line)</Label>
          <Textarea rows={3} value={recipients} onChange={(e) => setRecipients(e.target.value)} />
          <div className="flex justify-end"><Button size="sm" onClick={save} disabled={saving}>{saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save recipients</Button></div>
        </div>

        <div className="border-t pt-4 space-y-3">
          <div className="font-medium text-sm">Send a test</div>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2"><Label>Send to</Label><Input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="you@squarepegpizzeria.com" /></div>
            <div><Label>For the day</Label><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
            <div><Label>Which email</Label>
              <Select value={which} onValueChange={setWhich}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All stores (hr@ version)</SelectItem>
                  <SelectItem value="promo_r21">Fundraiser reminder: 3 weeks before</SelectItem>
                  <SelectItem value="promo_r7">Fundraiser reminder: 1 week before</SelectItem>
                  <SelectItem value="promo_r1">Fundraiser reminder: day before</SelectItem>
                  {locations.map((l) => <SelectItem key={l.id} value={l.id}>{l.name} store email</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <Button onClick={sendTest} disabled={sending || !to}>{sending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}Send test</Button>
          {result && <div className="text-sm text-muted-foreground">{result}</div>}
          <div className="text-xs text-muted-foreground">Only confirmed bookings are included, plus store events, entertainment and promotions on that day.</div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

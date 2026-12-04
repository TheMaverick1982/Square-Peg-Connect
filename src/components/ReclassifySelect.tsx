import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRightLeft, Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useToast } from "@/hooks/use-toast";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { LeadKind } from "@/lib/leadEmail";

const SECTIONS: { kind: LeadKind; label: string; page: string }[] = [
  { kind: "catering", label: "Catering", page: "/catering" },
  { kind: "large_reservation", label: "Large Reservations", page: "/large-reservations" },
  { kind: "kids_class", label: "Pizza Making Classes", page: "/kids-classes" },
  { kind: "fundraiser", label: "Tuesday Fundraisers", page: "/tuesday-fundraisers" },
];

/** "Reclassify": move a request to another section (it's removed from this one, so it never shows up twice). */
export function ReclassifySelect({ kind, id, name, onMoved, stayHere }: { kind: LeadKind; id: string | number; name?: string; onMoved: () => void; stayHere?: boolean }) {
  const { toast } = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const here = SECTIONS.find((s) => s.kind === kind)!;

  const move = async (to: LeadKind) => {
    const target = SECTIONS.find((s) => s.kind === to)!;
    if (!window.confirm(`Move ${name || "this request"} from ${here.label} to ${target.label}?\n\nIt will be removed from ${here.label}. Dates, contact info, notes, files and status come along.`)) return;
    setBusy(true);
    const { error } = await supabase.rpc("reclassify_request", { p_from: kind, p_id: String(id), p_to: to });
    setBusy(false);
    if (error) {
      toast({ title: "Couldn't move it", description: /reclassify_request/.test(error.message) ? "Run the reclassify SQL in Supabase first." : error.message, variant: "destructive" });
      return;
    }
    toast({ title: `Moved to ${target.label}`, description: `${name || "The request"} is no longer in ${here.label}.` });
    onMoved();
    if (!stayHere) navigate(target.page);
  };

  return (
    <div className="grid gap-1.5">
      <Label className="text-xs flex items-center gap-1"><ArrowRightLeft className="w-3.5 h-3.5" />Reclassify</Label>
      <Select value="" onValueChange={(v) => move(v as LeadKind)} disabled={busy}>
        <SelectTrigger className="h-9">
          {busy ? <span className="flex items-center gap-2 text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" />Moving…</span> : <SelectValue placeholder={`Move to another section…`} />}
        </SelectTrigger>
        <SelectContent>
          {SECTIONS.filter((s) => s.kind !== kind).map((s) => <SelectItem key={s.kind} value={s.kind}>Move to {s.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

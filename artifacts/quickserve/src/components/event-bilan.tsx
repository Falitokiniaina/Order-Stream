import { useEffect, useMemo, useRef, useState } from "react";
import { useGetEventBilan, getGetEventBilanQueryKey, type EventBilan, type BilanArticle } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { FileDown, FileText, Loader2, RefreshCw } from "lucide-react";

// ─── Bilan de fin d'événement ───────────────────────────────────────────────
// Une page A4 (794 × 1123 px à 96 dpi) pensée pour être envoyée par mail au
// responsable de l'événement juste après la fermeture, puis réutilisée comme
// base de référence pour organiser l'édition suivante.
// Le PDF est produit dans le navigateur : la feuille affichée en aperçu est
// photographiée (html-to-image) puis posée sur une page A4 (jsPDF).

const PAGE_W = 794;
const PAGE_H = 1123;
const NOTE_MAX = 700;

// Couleurs en hexadécimal (et non en variables CSS) pour un rendu identique à l'écran et dans le PDF.
const C = {
  orange: "#F05A28",
  orangeSoft: "#FDE8DF",
  amber: "#F2A93B",
  teal: "#2AA7A7",
  ink: "#2A211C",
  muted: "#7C7068",
  line: "#EEE6DE",
  paper: "#FBF8F4",
  green: "#2E9E5B",
  red: "#D64545",
};

const eur = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const eur0 = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const num1 = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const pct = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);

const TZ = "Europe/Paris";
const fmtDate = (d: Date, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, ...opts }).format(d);
const fmtHeure = (d: Date) => fmtDate(d, { hour: "2-digit", minute: "2-digit" }).replace(":", "h");
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function periodeLabel(b: EventBilan) {
  if (!b.premiere_commande || !b.derniere_commande) return "Aucune vente enregistrée";
  const d1 = new Date(b.premiere_commande);
  const d2 = new Date(b.derniere_commande);
  const jour1 = fmtDate(d1, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const jour2 = fmtDate(d2, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const minutes = Math.max(0, Math.round((d2.getTime() - d1.getTime()) / 60000));
  const duree = `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")} de vente`;
  if (jour1 === jour2) return `${capitalize(jour1)} · ${fmtHeure(d1)} – ${fmtHeure(d2)} · ${duree}`;
  return `Du ${fmtDate(d1, { day: "numeric", month: "long" })} ${fmtHeure(d1)} au ${jour2} ${fmtHeure(d2)}`;
}

// Points clés calculés automatiquement : ce qu'il faut retenir pour la prochaine édition.
function pointsCles(b: EventBilan): string[] {
  const points: string[] = [];
  const pic = [...b.ventes_par_heure].sort((x, y) => y.nb_commandes - x.nb_commandes)[0];
  if (pic && b.nb_commandes_payees > 0) {
    const h = parseInt(pic.heure.slice(11, 13), 10);
    points.push(`Pointe ${h}h–${h + 1}h : ${pic.nb_commandes} commandes (${pct(pic.nb_commandes, b.nb_commandes_payees)} %). Renforcer caisse et préparation.`);
  }
  const ruptures = b.articles.filter(a => a.stock_initial > 0 && a.reste === 0);
  if (ruptures.length > 0) {
    points.push(`Rupture : ${ruptures.map(a => a.nom).join(", ")}. Prévoir environ +20 % de stock.`);
  }
  const lents = b.nb_commandes_payees > 0 ? b.articles.filter(a => a.stock_initial >= 10 && a.vendu / a.stock_initial < 0.4) : [];
  if (lents.length > 0) {
    const liste = lents.slice(0, 3).map(a => `${a.nom} (${pct(a.vendu, a.stock_initial)} %)`).join(", ");
    points.push(`Peu écoulés : ${liste}. Réduire le stock.`);
  }
  const topCa = [...b.articles].sort((x, y) => y.chiffre_affaires - x.chiffre_affaires)[0];
  if (topCa && b.ca_total > 0 && topCa.chiffre_affaires > 0) {
    points.push(`${topCa.nom} : ${pct(topCa.chiffre_affaires, b.ca_total)} % du chiffre d'affaires à lui seul.`);
  }
  const nonAbouties = b.nb_commandes_expirees + b.nb_commandes_abandonnees;
  const tentatives = nonAbouties + b.nb_commandes_payees;
  if (nonAbouties > 0 && tentatives > 0) {
    points.push(`${nonAbouties} ${nonAbouties > 1 ? "paniers non aboutis" : "panier non abouti"} (${pct(nonAbouties, tentatives)} % des commandes créées).`);
  }
  const nonRemises = b.nb_commandes_non_livrees + b.nb_commandes_livrees_partiellement;
  if (nonRemises > 0) {
    points.push(`${nonRemises} ${nonRemises > 1 ? "commandes payées pas entièrement remises" : "commande payée pas entièrement remise"}.`);
  }
  return points.slice(0, 5);
}

// ─── Bouton + fenêtre d'aperçu ──────────────────────────────────────────────

export function EventBilanButton({ eventId }: { eventId: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} className="gap-2">
        <FileText size={15} /> Bilan PDF
      </Button>
      {open && <EventBilanDialog eventId={eventId} onClose={() => setOpen(false)} />}
    </>
  );
}

function EventBilanDialog({ eventId, onClose }: { eventId: number; onClose: () => void }) {
  const { toast } = useToast();
  const { data: bilan, refetch, isFetching, isError } = useGetEventBilan(eventId, {
    query: { queryKey: getGetEventBilanQueryKey(eventId), refetchOnWindowFocus: false },
  });
  const noteKey = `quickserve_bilan_note_${eventId}`;
  const [note, setNote] = useState(() => localStorage.getItem(noteKey) ?? "");
  const [exporting, setExporting] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);

  // La note est gardée dans le navigateur pour ne pas la perdre si l'on ferme la fenêtre.
  useEffect(() => { localStorage.setItem(noteKey, note); }, [noteKey, note]);

  // Aperçu réduit pour tenir dans la fenêtre ; la feuille elle-même reste à 794 px pour l'export.
  const previewRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.7);
  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    const update = () => setScale(Math.min(1, (el.clientWidth - 2) / PAGE_W));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [bilan]);

  const handleExport = async () => {
    if (!sheetRef.current || !bilan) return;
    setExporting(true);
    try {
      const [{ toJpeg }, { jsPDF }] = await Promise.all([import("html-to-image"), import("jspdf")]);
      const image = await toJpeg(sheetRef.current, {
        pixelRatio: 3,
        quality: 0.92,
        backgroundColor: "#ffffff",
        width: PAGE_W,
        height: PAGE_H,
      });
      const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
      pdf.addImage(image, "JPEG", 0, 0, 210, 297);
      pdf.setProperties({ title: `Bilan – ${bilan.evenement.nom}`, subject: "Bilan d'événement", creator: "QuickServe" });
      const jour = bilan.derniere_commande ? bilan.derniere_commande.slice(0, 10) : new Date().toISOString().slice(0, 10);
      pdf.save(`bilan-${bilan.evenement.slug_url}-${jour}.pdf`);
      toast({ title: "PDF téléchargé", description: "Prêt à être joint à un mail." });
    } catch (e) {
      console.error(e);
      toast({ title: "Échec de la génération du PDF", variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-w-5xl w-[96vw] max-h-[94vh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>Bilan de l'événement</DialogTitle>
          <DialogDescription>Une page A4 récapitulative, à envoyer au responsable et à garder comme référence pour la prochaine édition.</DialogDescription>
        </DialogHeader>

        <div className="grid lg:grid-cols-[280px_1fr] gap-5">
          <div className="space-y-4">
            <div className="grid gap-2">
              <Label htmlFor="bilan-note">Note de l'organisateur (facultatif)</Label>
              <Textarea
                id="bilan-note"
                value={note}
                maxLength={NOTE_MAX}
                onChange={e => setNote(e.target.value)}
                placeholder="Météo, incidents, remerciements, idées pour la prochaine fois…"
                className="min-h-[160px] text-sm"
              />
              <p className="text-xs text-muted-foreground text-right">{note.length} / {NOTE_MAX}</p>
            </div>
            <Button className="w-full gap-2" onClick={handleExport} disabled={!bilan || exporting}>
              {exporting ? <Loader2 size={16} className="animate-spin" /> : <FileDown size={16} />}
              {exporting ? "Génération…" : "Télécharger le PDF"}
            </Button>
            <Button variant="outline" className="w-full gap-2" onClick={() => refetch()} disabled={isFetching}>
              <RefreshCw size={15} className={isFetching ? "animate-spin" : ""} /> Actualiser les chiffres
            </Button>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Les chiffres comptent les commandes encaissées (payées, livrées ou partiellement livrées). L'aperçu ci-contre est exactement le PDF produit.
            </p>
          </div>

          <div ref={previewRef} className="min-w-0">
            {isError && <div className="text-sm text-destructive">Impossible de charger le bilan.</div>}
            {!bilan && !isError && <div className="text-sm text-muted-foreground py-20 text-center">Chargement du bilan…</div>}
            {bilan && (
              <div className="rounded-md border shadow-sm overflow-hidden bg-white" style={{ width: PAGE_W * scale, height: PAGE_H * scale }}>
                <div style={{ transform: `scale(${scale})`, transformOrigin: "top left", width: PAGE_W, height: PAGE_H }}>
                  <BilanSheet ref={sheetRef} bilan={bilan} note={note} />
                </div>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── La feuille A4 ──────────────────────────────────────────────────────────

function SectionTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8 }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: C.orange }}>{children}</div>
      {right && <div style={{ fontSize: 9, color: C.muted }}>{right}</div>}
    </div>
  );
}

function Card({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div style={{ background: C.paper, border: `1px solid ${C.line}`, borderRadius: 12, padding: "12px 14px", ...style }}>
      {children}
    </div>
  );
}

function Kpi({ label, value, sub, accent }: { label: string; value: string; sub: string; accent?: boolean }) {
  return (
    <div style={{
      flex: 1, borderRadius: 12, padding: "11px 14px",
      background: accent ? C.orange : C.paper,
      border: `1px solid ${accent ? C.orange : C.line}`,
      color: accent ? "#fff" : C.ink,
    }}>
      <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", opacity: accent ? 0.85 : 1, color: accent ? "#fff" : C.muted }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 800, lineHeight: 1.15, marginTop: 3, letterSpacing: "-0.01em" }}>{value}</div>
      <div style={{ fontSize: 9.5, marginTop: 2, color: accent ? "rgba(255,255,255,0.9)" : C.muted }}>{sub}</div>
    </div>
  );
}

function PaymentsBlock({ b }: { b: EventBilan }) {
  const rows = [
    { label: "Carte bancaire", value: b.ca_cb, color: C.orange },
    { label: "Espèces", value: b.ca_especes, color: C.amber },
    { label: "Chèques", value: b.ca_cheque, color: C.teal },
  ];
  const total = b.ca_cb + b.ca_especes + b.ca_cheque;
  return (
    <Card style={{ flex: 1 }}>
      <SectionTitle>Encaissements</SectionTitle>
      <div style={{ display: "flex", height: 14, borderRadius: 7, overflow: "hidden", background: C.line, marginBottom: 12 }}>
        {rows.filter(r => r.value > 0).map(r => (
          <div key={r.label} style={{ width: `${(r.value / (total || 1)) * 100}%`, background: r.color }} />
        ))}
      </div>
      {rows.map(r => (
        <div key={r.label} style={{ display: "flex", alignItems: "center", fontSize: 11, padding: "4px 0", borderBottom: `1px dashed ${C.line}` }}>
          <span style={{ width: 9, height: 9, borderRadius: 3, background: r.color, marginRight: 8 }} />
          <span style={{ flex: 1, color: C.ink }}>{r.label}</span>
          <span style={{ fontWeight: 700, color: C.ink, marginRight: 10 }}>{eur.format(r.value)}</span>
          <span style={{ width: 34, textAlign: "right", color: C.muted, fontSize: 10 }}>{pct(r.value, total)} %</span>
        </div>
      ))}
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 9, fontSize: 9.5, color: C.muted }}>
        <span>Plus petit panier <b style={{ color: C.ink }}>{eur.format(b.panier_min)}</b></span>
        <span>Plus gros panier <b style={{ color: C.ink }}>{eur.format(b.panier_max)}</b></span>
      </div>
    </Card>
  );
}

function HoursChart({ b }: { b: EventBilan }) {
  const data = b.ventes_par_heure;
  const max = Math.max(1, ...data.map(d => d.nb_commandes));
  const plusieursJours = new Set(data.map(d => d.heure.slice(0, 10))).size > 1;
  const chartH = 80;
  const showEvery = data.length > 14 ? 2 : 1;
  return (
    <Card style={{ flex: 1.25 }}>
      <SectionTitle right="commandes encaissées par heure">Affluence</SectionTitle>
      {data.length === 0 ? (
        <div style={{ height: chartH + 30, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: C.muted }}>Aucune vente</div>
      ) : (
        <div style={{ display: "flex", alignItems: "flex-end", gap: 4, height: chartH + 30 }}>
          {data.map((d, i) => {
            const isPeak = d.nb_commandes === max;
            const h = parseInt(d.heure.slice(11, 13), 10);
            const jour = plusieursJours ? `${d.heure.slice(8, 10)}/${d.heure.slice(5, 7)} ` : "";
            return (
              <div key={d.heure} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", height: "100%" }}>
                <div style={{ fontSize: 9, fontWeight: 700, color: isPeak ? C.orange : C.ink, marginBottom: 2 }}>{d.nb_commandes}</div>
                <div style={{ width: "100%", maxWidth: 34, height: Math.max(3, (d.nb_commandes / max) * chartH), background: isPeak ? C.orange : "#F6C7B2", borderRadius: "4px 4px 1px 1px" }} />
                <div style={{ fontSize: 8.5, color: C.muted, marginTop: 4, whiteSpace: "nowrap", height: 11 }}>{i % showEvery === 0 ? `${jour}${h}h` : ""}</div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function TopArticles({ b }: { b: EventBilan }) {
  const top = b.articles.filter(a => a.vendu > 0).slice(0, 5);
  const max = Math.max(1, ...top.map(a => a.vendu));
  const medals = [C.orange, "#F37B4E", "#F59C74", "#F7B89A", "#F9CFBB"];
  return (
    <Card style={{ flex: 1.25 }}>
      <SectionTitle right="quantité · CA">Top 5 articles</SectionTitle>
      {top.length === 0 && <div style={{ fontSize: 11, color: C.muted }}>Aucune vente</div>}
      {top.map((a, i) => (
        <div key={a.article_id} style={{ display: "flex", alignItems: "center", marginBottom: 7 }}>
          <div style={{ width: 18, height: 18, borderRadius: 9, background: medals[i], color: "#fff", fontSize: 10, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", marginRight: 8, flexShrink: 0 }}>{i + 1}</div>
          <div style={{ width: 128, fontSize: 10.5, fontWeight: 600, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginRight: 8 }}>{a.nom}</div>
          <div style={{ flex: 1, height: 9, background: C.line, borderRadius: 5, overflow: "hidden" }}>
            <div style={{ width: `${(a.vendu / max) * 100}%`, height: "100%", background: medals[i], borderRadius: 5 }} />
          </div>
          <span style={{ width: 30, textAlign: "right", fontSize: 11, fontWeight: 800, color: C.ink }}>{a.vendu}</span>
          <span style={{ width: 44, textAlign: "right", fontSize: 9.5, color: C.muted }}>{eur0.format(a.chiffre_affaires)}</span>
        </div>
      ))}
    </Card>
  );
}

function OrdersBlock({ b }: { b: EventBilan }) {
  const rows: { label: string; value: number; color: string }[] = [
    { label: "Livrées", value: b.nb_commandes_livrees, color: C.green },
    { label: "Livrées en partie", value: b.nb_commandes_livrees_partiellement, color: C.amber },
    { label: "Payées, non remises", value: b.nb_commandes_non_livrees, color: C.orange },
  ];
  const perdues: { label: string; value: number }[] = [
    { label: "Réservations expirées", value: b.nb_commandes_expirees },
    { label: "Paniers non validés", value: b.nb_commandes_abandonnees },
    { label: "Supprimées", value: b.nb_commandes_supprimees },
  ];
  return (
    <Card style={{ flex: 1 }}>
      <SectionTitle right={`${b.nb_commandes_payees} encaissées`}>Commandes</SectionTitle>
      {rows.map(r => (
        <div key={r.label} style={{ display: "flex", alignItems: "center", fontSize: 10.5, padding: "3px 0" }}>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: r.color, marginRight: 7 }} />
          <span style={{ flex: 1, color: C.ink }}>{r.label}</span>
          <b style={{ color: C.ink }}>{r.value}</b>
        </div>
      ))}
      <div style={{ borderTop: `1px solid ${C.line}`, margin: "6px 0 4px" }} />
      <div style={{ fontSize: 9.5, color: C.muted, lineHeight: 1.45 }}>
        <span style={{ fontWeight: 700, color: C.ink }}>Non abouties · </span>
        {perdues.map(r => `${r.value} ${r.label.toLowerCase()}`).join(" · ")}
      </div>
      {b.preparateurs.length > 0 && (
        <>
          <div style={{ borderTop: `1px solid ${C.line}`, margin: "6px 0 4px" }} />
          <div style={{ fontSize: 9, color: C.muted, lineHeight: 1.45 }}>
            <span style={{ fontWeight: 700, color: C.ink }}>Préparateurs · </span>
            {b.preparateurs.map(p => `${p.nom} ${p.nb_commandes}`).join(" · ")}
          </div>
        </>
      )}
    </Card>
  );
}

function StockTable({ articles }: { articles: BilanArticle[] }) {
  // Au-delà de 22 articles, les moins vendus sont regroupés sur une ligne pour tenir sur la page.
  const MAX_ROWS = 22;
  let rows = articles;
  let autres: BilanArticle | null = null;
  if (articles.length > MAX_ROWS) {
    rows = articles.slice(0, MAX_ROWS - 1);
    const rest = articles.slice(MAX_ROWS - 1);
    autres = {
      article_id: -1, nom: `Autres (${rest.length} articles)`, prix: 0,
      stock_initial: rest.reduce((s, a) => s + a.stock_initial, 0),
      vendu: rest.reduce((s, a) => s + a.vendu, 0),
      reste: rest.reduce((s, a) => s + a.reste, 0),
      chiffre_affaires: rest.reduce((s, a) => s + a.chiffre_affaires, 0),
    };
  }
  const all = autres ? [...rows, autres] : rows;
  const compact = all.length > 12;
  const fs = compact ? 9 : 10.5;
  const pad = compact ? "2.5px 6px" : "3.5px 6px";
  const tot = all.reduce((t, a) => ({ s: t.s + a.stock_initial, v: t.v + a.vendu, r: t.r + a.reste, ca: t.ca + a.chiffre_affaires }), { s: 0, v: 0, r: 0, ca: 0 });
  const th: React.CSSProperties = { fontSize: 8.5, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: C.muted, padding: "5px 6px", textAlign: "right", borderBottom: `1.5px solid ${C.ink}` };
  const td: React.CSSProperties = { fontSize: fs, padding: pad, textAlign: "right", color: C.ink, borderBottom: `1px solid ${C.line}` };
  return (
    <div>
      <SectionTitle right="vendu = commandes encaissées · reste = stock initial − vendu">État du stock par article</SectionTitle>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={{ ...th, textAlign: "left" }}>Article</th>
            <th style={th}>Prix</th>
            <th style={th}>Stock initial</th>
            <th style={th}>Vendu</th>
            <th style={th}>Reste</th>
            <th style={{ ...th, textAlign: "left", paddingLeft: 14, width: 150 }}>Écoulement</th>
            <th style={th}>CA</th>
          </tr>
        </thead>
        <tbody>
          {all.map(a => {
            const taux = a.stock_initial > 0 ? Math.min(1, a.vendu / a.stock_initial) : 0;
            const rupture = a.stock_initial > 0 && a.reste === 0;
            const barColor = rupture ? C.red : taux >= 0.7 ? C.orange : taux >= 0.4 ? C.amber : "#C9BDB3";
            return (
              <tr key={a.article_id}>
                <td style={{ ...td, textAlign: "left", fontWeight: 600, maxWidth: 210, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.nom}</td>
                <td style={{ ...td, color: C.muted }}>{a.prix > 0 ? eur.format(a.prix) : "—"}</td>
                <td style={td}>{a.stock_initial}</td>
                <td style={{ ...td, fontWeight: 700 }}>{a.vendu}</td>
                <td style={{ ...td, color: rupture ? C.red : C.ink, fontWeight: rupture ? 700 : 400 }}>{rupture ? "0 · rupture" : a.reste}</td>
                <td style={{ ...td, textAlign: "left", paddingLeft: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <div style={{ flex: 1, height: compact ? 6 : 7, background: C.line, borderRadius: 4, overflow: "hidden" }}>
                      <div style={{ width: `${taux * 100}%`, height: "100%", background: barColor, borderRadius: 4 }} />
                    </div>
                    <span style={{ width: 30, textAlign: "right", fontSize: fs - 1, color: C.muted }}>{Math.round(taux * 100)} %</span>
                  </div>
                </td>
                <td style={{ ...td, fontWeight: 600 }}>{eur.format(a.chiffre_affaires)}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td style={{ ...td, textAlign: "left", fontWeight: 800, borderBottom: "none", borderTop: `1.5px solid ${C.ink}` }}>Total</td>
            <td style={{ ...td, borderBottom: "none", borderTop: `1.5px solid ${C.ink}` }} />
            <td style={{ ...td, fontWeight: 800, borderBottom: "none", borderTop: `1.5px solid ${C.ink}` }}>{tot.s}</td>
            <td style={{ ...td, fontWeight: 800, borderBottom: "none", borderTop: `1.5px solid ${C.ink}` }}>{tot.v}</td>
            <td style={{ ...td, fontWeight: 800, borderBottom: "none", borderTop: `1.5px solid ${C.ink}` }}>{tot.r}</td>
            <td style={{ ...td, textAlign: "left", paddingLeft: 14, color: C.muted, borderBottom: "none", borderTop: `1.5px solid ${C.ink}` }}>{pct(tot.v, tot.s)} % du stock vendu</td>
            <td style={{ ...td, fontWeight: 800, borderBottom: "none", borderTop: `1.5px solid ${C.ink}` }}>{eur.format(tot.ca)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

const BilanSheet = ({ ref, bilan: b, note }: { ref: React.Ref<HTMLDivElement>; bilan: EventBilan; note: string }) => {
  const noteTrim = note.trim();
  // Avec une note, on garde les 4 points les plus importants pour que tout tienne sur la page.
  const points = useMemo(() => pointsCles(b).slice(0, noteTrim ? 4 : 5), [b, noteTrim]);
  const genere = new Date(b.genere_le);
  const tauxLivraison = pct(b.nb_commandes_livrees, b.nb_commandes_payees);

  return (
    <div
      ref={ref}
      style={{
        width: PAGE_W, height: PAGE_H, background: "#fff", color: C.ink, overflow: "hidden",
        fontFamily: "Inter, Outfit, 'Segoe UI', system-ui, sans-serif", display: "flex", flexDirection: "column",
      }}
    >
      {/* En-tête */}
      <div style={{ background: `linear-gradient(120deg, ${C.orange} 0%, #F37A3A 55%, ${C.amber} 100%)`, color: "#fff", padding: "22px 36px 18px", position: "relative", overflow: "hidden" }}>
        <div style={{ position: "absolute", right: -60, top: -70, width: 220, height: 220, borderRadius: 110, background: "rgba(255,255,255,0.10)" }} />
        <div style={{ position: "absolute", right: 90, bottom: -90, width: 160, height: 160, borderRadius: 80, background: "rgba(255,255,255,0.08)" }} />
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", position: "relative" }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.2em", textTransform: "uppercase", opacity: 0.9 }}>Bilan d'événement</div>
            <div style={{ fontSize: 27, fontWeight: 800, lineHeight: 1.15, marginTop: 4, letterSpacing: "-0.01em" }}>{b.evenement.nom}</div>
            <div style={{ fontSize: 11.5, marginTop: 6, opacity: 0.95 }}>{periodeLabel(b)}</div>
          </div>
          <div style={{ textAlign: "right", flexShrink: 0, marginLeft: 20 }}>
            <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: "0.02em" }}>QuickServe</div>
            <div style={{ fontSize: 9.5, opacity: 0.9, marginTop: 2 }}>Édité le {fmtDate(genere, { day: "2-digit", month: "2-digit", year: "numeric" })} à {fmtHeure(genere)}</div>
          </div>
        </div>
      </div>

      <div style={{ flex: 1, padding: "18px 36px 0", display: "flex", flexDirection: "column", gap: 12, minHeight: 0 }}>
        {/* Indicateurs clés */}
        <div style={{ display: "flex", gap: 10 }}>
          <Kpi accent label="Chiffre d'affaires" value={eur.format(b.ca_total)} sub={`${b.nb_commandes_payees} commandes encaissées`} />
          <Kpi label="Commandes livrées" value={`${b.nb_commandes_livrees}`} sub={`${tauxLivraison} % des commandes payées`} />
          <Kpi label="Panier moyen" value={eur.format(b.panier_moyen)} sub={`Médiane ${eur.format(b.panier_median)}`} />
          <Kpi label="Articles vendus" value={`${b.nb_articles_vendus}`} sub={`${num1.format(b.articles_par_commande)} articles par commande`} />
        </div>

        <div style={{ display: "flex", gap: 12 }}>
          <PaymentsBlock b={b} />
          <HoursChart b={b} />
        </div>

        <div style={{ display: "flex", gap: 12 }}>
          <TopArticles b={b} />
          <OrdersBlock b={b} />
        </div>

        <StockTable articles={b.articles} />

        {/* Points clés + note */}
        <div style={{ display: "flex", gap: 12, flex: 1, minHeight: 120, marginBottom: 12 }}>
          <div style={{ flex: noteTrim ? 1.15 : 1, background: C.orangeSoft, borderRadius: 12, padding: "12px 14px", overflow: "hidden" }}>
            <SectionTitle>À retenir pour la prochaine édition</SectionTitle>
            {points.length === 0 && <div style={{ fontSize: 10.5, color: C.muted }}>Pas assez de ventes pour tirer des enseignements.</div>}
            {points.map((p, i) => (
              <div key={i} style={{ display: "flex", fontSize: 10, lineHeight: 1.4, marginBottom: 4, color: C.ink }}>
                <span style={{ color: C.orange, fontWeight: 800, marginRight: 6 }}>›</span>
                <span>{p}</span>
              </div>
            ))}
          </div>
          {noteTrim && (
            <div style={{ flex: 1, border: `1.5px solid ${C.line}`, borderLeft: `4px solid ${C.orange}`, borderRadius: 12, padding: "12px 14px", overflow: "hidden" }}>
              <SectionTitle>Note de l'organisateur</SectionTitle>
              <div style={{ fontSize: 10.5, lineHeight: 1.5, whiteSpace: "pre-wrap", color: C.ink, wordBreak: "break-word" }}>{noteTrim}</div>
            </div>
          )}
        </div>
      </div>

      {/* Pied de page */}
      <div style={{ padding: "8px 36px", borderTop: `1px solid ${C.line}`, display: "flex", justifyContent: "space-between", fontSize: 8.5, color: C.muted }}>
        <span>Montants TTC encaissés · CB + espèces + chèques = chiffre d'affaires</span>
        <span>QuickServe · /{b.evenement.slug_url}</span>
      </div>
    </div>
  );
};
